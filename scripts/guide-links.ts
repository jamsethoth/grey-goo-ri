// The reading guide's links (#786), for the Flow's two Declared Commands: `list` prints each changed file's link into
// the PR's diff with the lines the diff shows, for the guide's writer; `check` reads the guide in the PR's body and
// fails on a link that names no place in the diff, or a changed file or test named with no link.
import { createHash } from 'node:crypto';
import * as exec from '../lib/exec.ts';
import * as ghAnswer from '../lib/gh-answer.ts';

export const USAGE = 'usage: node scripts/guide-links.ts list|check';

// The lines the script prints and its exit code: 0 for the list, or a guide whose links hold; 1 for a guide with a
// fault, a line for each, or a failed read; 2 for a usage error.
export interface GuideLinksResult {
  code: number;
  lines: string[];
}

// A file of the diff: its path, the lines the diff shows (`right` the new file's, GitHub's R; `left` the old one's, L)
// and the titles of the tests it shows, whether added, removed or kept.
// shortcut: a path git quotes, such as one with a non-ASCII letter, and a title on the line after its `test(` are not
// read, so a name of either kind passes with no link; read them when a guide misses one.
interface ChangedFile {
  path: string;
  shown: { right: number[]; left: number[] };
  tests: string[];
}

function changedFiles(diff: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  let next = { right: 0, left: 0 };
  for (const line of diff.split('\n')) {
    const file = files.at(-1);
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (line.startsWith('diff --git ')) {
      files.push({ path: line.split(' b/').at(-1) ?? '', shown: { right: [], left: [] }, tests: [] });
      next = { right: 0, left: 0 };
    } else if (hunk) next = { left: Number(hunk[1]), right: Number(hunk[2]) };
    else if (file && (next.right || next.left) && /^[-+ ]/.test(line)) {
      if (!line.startsWith('+')) file.shown.left.push(next.left++);
      if (!line.startsWith('-')) file.shown.right.push(next.right++);
      const title = /^.\s*(?:test|it)\((['"`])(.+?)\1/.exec(line)?.[2];
      if (title) file.tests.push(title);
    }
  }
  return files;
}

// GitHub's anchor for a file of a diff is the SHA-256 of its path.
const linkOf = (url: string, path: string) => `${url}/files#diff-${createHash('sha256').update(path).digest('hex')}`;

function ranges(side: string, lines: number[]) {
  const starts = lines.filter((line, i) => lines[i - 1] !== line - 1);
  const ends = lines.filter((line, i) => lines[i + 1] !== line + 1);
  return `${side} ${starts.map((from, i) => (from === ends[i] ? from : `${from}-${ends[i]}`)).join(', ')}`;
}

const list = (files: ChangedFile[], url: string) =>
  files.map(({ path, shown: { right, left } }) => {
    const sides = [right.length && ranges('R', right), left.length && ranges('L', left)].filter(Boolean);
    return [path, linkOf(url, path), ...(sides.length ? [sides.join('; ')] : [])].join(' ');
  });

// A Markdown link, whose text may hold an escaped bracket.
const LINK = /\[((?:[^\][\\]|\\.)*)\]\(([^)\s]+)\)/g;

function check(files: ChangedFile[], url: string, body: string) {
  // The PR body's template starts the guide with its heading and ends it with the `Closes` line.
  const guide = /^## Reading guide$([^]*?)(?:^Closes #|(?![^]))/m.exec(body)?.[1];
  if (guide === undefined) return ['the PR body has no reading guide'];
  const problems = new Set<string>();
  const unlinked = guide.replace(LINK, (link: string, text: string, target: string) => {
    if (!target.startsWith(`${url}/files`)) return link;
    const [, base, side, line] = /^(.*?)(?:([RL])(\d+))?$/.exec(target) ?? [];
    const file = files.find(({ path }) => linkOf(url, path) === base);
    const [, named, lineNamed] = /^`?([\w./-]*\.\w+)(?::(\d+))?`?$/.exec(text) ?? [];
    if (!file) problems.add(`[${text}]: the link names no file of the diff`);
    else if (side && !file.shown[side === 'R' ? 'right' : 'left'].includes(Number(line)))
      problems.add(`[${text}]: the diff shows no line ${side}${line} of ${file.path}`);
    else if ((named && !`/${file.path}`.endsWith(`/${named}`)) || (lineNamed && lineNamed !== line))
      problems.add(`[${text}]: the link goes to ${file.path}${line ? `:${line}` : ''}`);
    return '';
  });
  // A file is named by its path or by any shorter end of it, such as `add.ts` for `lib/add.ts`.
  const ends = (path: string) => path.split('/').map((_, i, parts) => parts.slice(i).join('/'));
  for (const name of files.flatMap(({ path, tests }) => [...ends(path), ...tests]))
    if (new RegExp(`(?<![\\w./-])${RegExp.escape(name)}(?![\\w/-]|\\.\\w)`).test(unlinked))
      problems.add(`${name}: named with no link into the diff`);
  return [...problems];
}

async function links(command: string, gh: (args: string[]) => Promise<string>): Promise<GuideLinksResult> {
  const view = ['pr', 'view', '--json', 'url,body'];
  const field = ghAnswer.fields(ghAnswer.answered(JSON.parse(await gh(view)), view));
  const url = ghAnswer.text(field('url'));
  const files = changedFiles(await gh(['pr', 'diff']));
  if (command === 'list') return { code: 0, lines: list(files, url) };
  const problems = check(files, url, ghAnswer.text(field('body')));
  return problems.length
    ? { code: 1, lines: problems }
    : { code: 0, lines: ["passed: the reading guide's links hold"] };
}

export async function main(argv: string[], gh: (args: string[]) => Promise<string>): Promise<GuideLinksResult> {
  const [command = ''] = argv;
  if (!['list', 'check'].includes(command)) return { code: 2, lines: [USAGE] };
  try {
    return await links(command, gh);
  } catch (err) {
    return { code: 1, lines: [`failed: ${(err as Error).message.split('\n')[0]}`] };
  }
}

if (import.meta.main) {
  const gh = async (args: string[]) => (await exec.run('gh', args, { cwd: process.cwd(), timeoutMs: 60_000 })).stdout;
  const { code, lines } = await main(process.argv.slice(2), gh);
  for (const line of lines) console.log(line);
  process.exitCode = code;
}
