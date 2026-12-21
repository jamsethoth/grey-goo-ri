// A name from git, a path or a branch, shown whole in a stop's comment (#687): git's quoting keeps it on one line, and
// the code span keeps its backticks and its spaces.

const LETTERS: Record<string, string> = {
  '\x07': 'a',
  '\b': 'b',
  '\t': 't',
  '\n': 'n',
  '\v': 'v',
  '\f': 'f',
  '\r': 'r',
  '"': '"',
  '\\': '\\',
};

// The name as git prints it with core.quotePath=false: one holding a double quote, a backslash or a control character
// is in double quotes with git's escapes, three octal digits for a control character with no letter; non-ASCII stays.
export const quote = (name: string): string => {
  // eslint-disable-next-line no-control-regex -- the control characters are what git quotes
  const quoted = name.replace(
    /[\x00-\x1f\x7f"\\]/g,
    (char) => `\\${LETTERS[char] ?? char.charCodeAt(0).toString(8).padStart(3, '0')}`,
  );
  return quoted === name ? name : `"${quoted}"`;
};

// The text as one CommonMark code span. Its fence is longer than any run of backticks in it, since CommonMark ends a
// span at a run as long as its fence. A text holding a backtick, or starting and ending with a space, is padded with
// one space each side, which CommonMark strips.
export const span = (text: string): string => {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = fence.length > 1 || (text.startsWith(' ') && text.endsWith(' ')) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
};
