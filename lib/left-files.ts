// What an Agent left in the worktree at a stop at needs-human, named in the stop's comment so the person who takes the
// Ticket over sees it. gg moves none of it (U10, #675 Q3). lib/terminal-report.ts and admission's corrupt-record hold
// import it.
import * as codeSpan from './code-span.ts';
import * as commentText from './comment-text.ts';
import * as effectErrors from './effect-errors.ts';
import * as labels from './labels.ts';
import * as publicText from './public-text.ts';

export interface LeftFilesContext extends commentText.KeepContext {
  git: {
    statusPaths(worktree: string): Promise<{ untracked: string[]; changed: string[] }>;
  };
  publicText: (text: string) => string;
  log: (line: string) => void;
}

// A path in one code span, quoted as git quotes it: git allows a backtick, a space or a line ending in a path. Past
// `limit` characters it is cut before the span closes, or the span would run on to the comment's next backtick.
const code = (text: string, limit: number) => {
  const quoted = codeSpan.quote(text);
  return codeSpan.span(quoted.length > limit ? `${publicText.firstCharacters(quoted, limit)}...` : quoted);
};

// The list whole, or past the limit its first files, how many more there are and the file that keeps them all. A path
// is then cut at 2,000 characters, which leaves its line room for the longest fence a file name can take.
function listOf(linesWith: (limit: number) => string[], keep: commentText.Keep): string {
  const whole = linesWith(Infinity).join('\n');
  if (whole.length <= publicText.DETAIL_LIMIT) return whole;
  const { shown, more } = publicText.headLines(linesWith(2000), publicText.DETAIL_LIMIT);
  return `${shown.join('\n')}\n\n${more ? `and ${more} more; ` : ''}${keep(whole)}`;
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
  const linesWith = (limit: number) => [
    ...paths.untracked.map((path) => `- ${code(context.publicText(path), limit)}, untracked`),
    ...paths.changed.map((path) => `- ${code(context.publicText(path), limit)}, changed and not committed`),
  ];
  const list = listOf(linesWith, commentText.keepIn(context));
  return list && `**Left in the worktree**, which gg moved none of:\n\n${list}`;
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
