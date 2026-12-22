// Redaction of the local directories in text gg publishes: commit messages, comments, PR bodies and Check output.
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as paths from './paths.ts';

// Errors, agent prose and Check output can all contain local directories; redact before hashing public bodies.
export function publicText(given: unknown, directories: (string | null | undefined)[] = []): string {
  // Configuration such as an unset model or effort arrives as null and renders as it always has.
  let text = String(given);
  const boundary = /(?<![\p{L}\p{N}_./\\~-])/u.source;
  const start = /(?<!\[local\])(?:file:\/\/\/?)?/.source;
  // A percent escape after the directory continues its last name, as a letter does.
  const end = /(?![\p{L}\p{N}_~-]|\.[\p{L}\p{N}_-]|%[0-9a-fA-F]{2})/u.source;
  // git and tools report canonical paths while gg was handed linked or 8.3 spellings, so both forms are masked.
  const masked = [...directories, homedir(), tmpdir(), fileURLToPath(new URL('../', import.meta.url))]
    .flatMap((path) => (path && isAbsolute(path) ? [path, paths.canonical(path)] : [path]))
    .map((path) =>
      path
        ?.replaceAll('\\', '/')
        .replace(/^\/\/\?\/UNC\//i, '//')
        .replace(/^\/\/\?\//, '')
        .replace(/\/+$/, ''),
    )
    .filter((path): path is string => !!path && path.length > 3 && path !== posix.parse(path).root)
    .filter((path) => path !== win32.parse(path).root)
    .flatMap((path) => {
      const windows = /^(?:[a-z]:\/|\/\/)/i.test(path);
      const aliases = [path];
      if (/^[a-z]:\//i.test(path)) aliases.push(`/?/${path}`, `/${path[0]}${path.slice(2)}`);
      if (path.startsWith('//')) aliases.push(`//?/UNC/${path.slice(2)}`, `file:${path}`);
      if (path.startsWith('/var/')) aliases.push(`/private${path}`);
      return aliases.map((alias) => ({ path: alias, windows, single: /^\/[^/]+$/.test(path) }));
    })
    .sort((first, second) => second.path.length - first.path.length);
  for (const { path, windows, single } of masked) {
    const folded = windows || process.platform === 'win32';
    // Short roots need boundaries; longer roots also occur inside flags such as -I/home/alice/inc.
    const directory = path
      .split('/')
      .map((part) => [...part].map((char) => pathChar(char, folded)).join(''))
      .join(/[\\/]+/.source);
    const pattern = (single ? boundary : '') + start + directory + end;
    text = text.replace(new RegExp(pattern, folded ? 'giu' : 'gu'), '[local]');
  }
  return text;
}

// File URLs, encodeURI and encodeURIComponent each escape a different set of characters, so any character an encoder
// may escape also matches its UTF-8 percent escape in either hex case; an escaped separator (%2F) is not matched.
// The case-insensitive flag folds literal letters only, so a folded match also takes the escapes of the other case.
// shortcut: an 8.3 alias is masked only when gg was given it; a known long path does not also mask its alias.
function pathChar(char: string, folded: boolean): string {
  const literal = char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // pathToFileURL escapes ~, which 8.3 names such as RUNNER~1 contain.
  if (/[\w.-]/.test(char)) return literal;
  const forms = folded ? [...new Set([char, char.toLowerCase(), char.toUpperCase()])] : [char];
  const escaped = forms.map((form) =>
    [...new TextEncoder().encode(form)]
      .map((byte) => `%${byte.toString(16).padStart(2, '0')}`)
      .join('')
      .replace(/[a-f]/g, (hex) => `[${hex}${hex.toUpperCase()}]`),
  );
  return `(?:${[literal, ...escaped].join('|')})`;
}

export type Redact = (text: string) => string;

export const publicTextFor =
  ({ worktree, commonDir, cwd }: { worktree?: string | null; commonDir?: string | null; cwd?: string | null }) =>
  (text: unknown): string =>
    publicText(text, [worktree, commonDir, cwd]);

// The last whole lines of `text` that fit in `limit` characters, or `fallback(text)` when no line fits. A partial first
// line could start inside a local path, where redaction no longer recognises it.
export function lastLines(text: string, limit: number, fallback: (text: string) => string): string {
  const cut = text.length - limit;
  if (cut <= 0) return text;
  // A newline that ends the text has no line after it to keep.
  const newline = text.indexOf('\n', cut - 1);
  return newline >= 0 && newline < text.length - 1 ? text.slice(newline + 1) : fallback(text);
}

// The tail every stop comment's detail is cut to (publicTail's default): a list held under it keeps its head in
// whichever comment carries it, the stop's or a fault's.
const DETAIL_LIMIT = 3000;

export const publicTail = (given: unknown, redact: Redact = publicText, limit = DETAIL_LIMIT): string =>
  lastLines(redact(String(given ?? '')), limit, (text) => text.slice(-limit));

// Where a hold's whole list is kept when its comment cuts it: the worktree, which the hold keeps (#694 Q2).
export const IN_WORKTREE = 'git status in the worktree lists them all';

// The first whole lines that fit under `limit`, or the head of a first line too long to fit, then `left`'s line for
// the count left out, with room kept for that last line.
function headLines(lines: string[], limit: number, left: (more: number) => string): string {
  let kept = 0;
  for (let size = 0; kept < lines.length && size + lines[kept]!.length + 1 <= limit - 200; kept++)
    size += lines[kept]!.length + 1;
  // A first line too long to fit keeps its head, so the comment still names a surface and the start of a path (#670).
  const shown = kept || !lines.length ? lines.slice(0, kept) : [`${lines[0]!.slice(0, limit - 300)}...`];
  const more = lines.length - shown.length;
  if (more) shown.push(left(more));
  return shown.join('\n');
}

// A list past DETAIL_LIMIT keeps its first whole lines, or the head of a first line too long to fit, and says how many
// it left out and `whole` keeps them all.
export const listHead = (lines: string[], whole = IN_WORKTREE): string =>
  headLines(lines, DETAIL_LIMIT, (more) => `and ${more} more; ${whole}`);

// A cut that keeps a text's head: the characters it may run to once redacted, and where the lines left out are kept.
export interface Head {
  limit: number;
  whole: string;
}

// Text posted whole, every line, while it is within its limit once redacted; past it, its first whole lines (#499).
// A first line that fits is a label kept apart and counted toward the limit, so the cut is of the lines under it and
// an over-long first line of those keeps its head.
export function publicHead(given: unknown, redact: Redact, { limit, whole }: Head): string {
  const text = redact(String(given ?? ''));
  if (text.length <= limit) return text;
  const left = (more: number) => `and ${more} more lines; ${whole}`;
  const [label, ...lines] = text.split('\n') as [string, ...string[]];
  if (!lines.length || label.length + 1 > limit - 200) return headLines([label, ...lines], limit, left);
  return `${label}\n${headLines(lines, limit - label.length - 1, left)}`;
}
