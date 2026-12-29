// The reading guide's links (#786), for the Flow's two Declared Commands: `list` prints each changed file's link into
// the PR's diff with the lines the diff shows, for the guide's writer; `check` reads the guide in the PR's body and
// fails on a link that names no place in the diff, a changed file or test named with no link, or text that would hide
// the rest of the PR's body or close another issue.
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

// A file of the diff: its path, the one it had before a rename, the lines the diff shows (`right` the new file's,
// GitHub's R; `left` the old one's, L) and the titles of the tests it shows, whether added, removed or kept.
interface ChangedFile {
  path: string;
  oldPath: string | undefined;
  shown: { right: number[]; left: number[] };
  tests: string[];
}

// git quotes a path that holds a quote, a backslash, a control character or a byte outside ASCII, as C does.
// These letters stand for the characters 7 to 13.
const ESCAPES = new Map(Array.from('abtnvfr', (letter, i) => [letter, String.fromCharCode(7 + i)]));
const unquoted = (path: string) =>
  path.startsWith('"')
    ? Buffer.from(
        path
          .slice(1, -1)
          .replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
            code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : (ESCAPES.get(code) ?? code),
          ),
        'latin1',
      ).toString()
    : path;

// A test's title written as a string, on its call's line or the next: `test(`, `it(` or `t.test(`, with any modifier.
// shortcut: a title that holds a value (a variable, a template's `${`) or an escape other than of a quote or backslash
// is not read, so its name passes with no link (#786 D2 A); read them when guides are seen to name one.
const TITLE =
  /\.?\b(?:test|it)(?:\.\w+)*\(\s*(['"`])((?:\\.|(?!\1)[^\\\n])+)(\1\s*(?:[,)]|$|\+\s*(?:['"`]|(?![^])))|$)/gm;

// A title that goes on past what is read (a longer line than git gives after `@@`, a joined string) ends in `…`. One of
// which fewer than 12 characters are read is left out, since those match prose that names no test.
const titlesIn = (text: string) =>
  [...text.matchAll(TITLE)]
    .filter(([, quote, title = '']) => quote !== '`' || !title.includes('${'))
    // A call such as `x.test('…')`, with nothing after its string, is a RegExp's.
    .filter(([call, , , end = '']) => !(call.startsWith('.') && end.endsWith(')')))
    .map(([, , title = '', end = '']) => title.replace(/\\(['"`\\])/g, '$1') + (/^.\s*[,)]?$/.test(end) ? '' : '…'))
    .filter((title) => !/^.{0,11}…$/.test(title));

// What the diff shows of one side of a file: its lines, and its tests, with the one git names after a hunk's `@@` when
// the test's own line is above the hunk.
function sideOf(hunks: string[], mark: '+' | '-') {
  const parts = hunks.map((hunk) => {
    const [head = '', ...lines] = hunk.split('\n');
    const [, left, right, within = ''] = /^@@ -(\d+)\S* \+(\d+)\S* @@ ?(.*)/.exec(head) ?? [];
    const from = Number(mark === '+' ? right : left);
    const text = lines.filter((line) => line.startsWith(' ') || line.startsWith(mark)).map((line) => line.slice(1));
    return { lines: text.map((_, i) => from + i), tests: [...titlesIn(within), ...titlesIn(text.join('\n'))] };
  });
  return { lines: parts.flatMap(({ lines }) => lines), tests: parts.flatMap(({ tests }) => tests) };
}

// Every line of a file's content starts with a mark, so `diff --git` and `@@` at a line's start are git's own.
const changedFiles = (diff: string): ChangedFile[] =>
  diff
    .split(/^(?=diff --git )/m)
    .filter((section) => section.startsWith('diff --git '))
    .map((section) => {
      const [header = '', ...hunks] = section.split(/^(?=@@ )/m);
      const [right, left] = [sideOf(hunks, '+'), sideOf(hunks, '-')];
      const renamed = (end: 'from' | 'to') => new RegExp(`^rename ${end} (.+)$`, 'm').exec(header)?.[1];
      // Both halves of git's line are one path, but for a rename.
      const [, quote = '', both = ''] = /^diff --git ("?)a\/(.+)\1 \1b\/\2\1$/m.exec(header) ?? [];
      const oldPath = renamed('from');
      return {
        path: unquoted(renamed('to') ?? `${quote}${both}${quote}`),
        oldPath: oldPath && unquoted(oldPath),
        shown: { right: right.lines, left: left.lines },
        tests: [...right.tests, ...left.tests],
      };
    });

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

// A file is named by its path or by any shorter end of it, such as `add.ts` for `lib/add.ts`, before a rename or after.
const endsOf = (path: string) => path.split('/').map((_, i, parts) => parts.slice(i).join('/'));
const namesOf = ({ path, oldPath }: ChangedFile) => [path, ...(oldPath ? [oldPath] : [])].flatMap(endsOf);

// A Markdown link, whose text may hold an escaped bracket.
const LINK = /\[((?:[^\][\\]|\\.)*)\]\(([^)\s]+)\)/g;

// A word that closes an issue, and the issue, as GitHub reads the two in a PR's body.
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+((?:https:\/\/\S+\/issues\/|[\w./-]*#|GH-)\d+)/gi;
// A code block, and HTML that Markdown reads up to its own end, wherever that is.
const OPEN_ENDED = /^[ \t>*+\-\d.)]*(?:`{3}|~{3})|<(?:[!?]|(?:pre|script|style|textarea)\b)/im;

// What in the guide would hide the PR's closing line and the fold below it, or close another issue on merge.
const harms = (guide: string, ticket: string | undefined) => [
  ...(OPEN_ENDED.test(guide) ? ['the guide holds a code block or HTML, which can hide the rest of the PR body'] : []),
  ...[...guide.matchAll(CLOSING)]
    .filter(([, issue]) => issue !== `#${ticket}`)
    .map(([words]) => `"${words}": GitHub would close that issue on merge`),
];

// A name as the text it matches: whole, or from its start for a title that goes on.
const namePattern = (name: string) =>
  name.endsWith('…') ? RegExp.escape(name.slice(0, -1)) : `${RegExp.escape(name)}(?![\\w/-]|\\.\\w)`;

function check(files: ChangedFile[], url: string, body: string) {
  // The PR body's template starts the guide with its heading and ends it with the `Closes` line above its fold. The
  // guide may hold such a line too, so the last one ends it.
  const below = /^## Reading guide$([^]*)/m.exec(body)?.[1] ?? '';
  const closing = [...below.matchAll(/^Closes #(\d+)\s+<details>/gm)].at(-1);
  const guide = below.slice(0, closing?.index);
  if (!guide.trim()) return ['the PR body has no reading guide'];
  const problems = new Set(harms(guide, closing?.[1]));
  const unlinked = guide.replace(LINK, (link: string, text: string, target: string) => {
    if (!target.startsWith(`${url}/files`)) return link;
    const [, base, side, line] = /^(.*?)(?:([RL])(\d+))?$/.exec(target) ?? [];
    const file = files.find(({ path }) => linkOf(url, path) === base);
    const [, named, lineNamed] = /^`?([\w./-]*\.\w+)(?::(\d+))?`?$/.exec(text) ?? [];
    if (!file) problems.add(`[${text}]: the link names no file of the diff`);
    else if (side && !file.shown[side === 'R' ? 'right' : 'left'].includes(Number(line)))
      problems.add(`[${text}]: the diff shows no line ${side}${line} of ${file.path}`);
    else if ((named && !namesOf(file).includes(named)) || (lineNamed && lineNamed !== line))
      problems.add(`[${text}]: the link goes to ${file.path}${line ? `:${line}` : ''}`);
    return '';
  });
  const names = files.flatMap((file) => [...namesOf(file), ...file.tests]);
  for (const name of names)
    if (new RegExp(`(?<![\\w./-])${namePattern(name)}`).test(unlinked))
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
