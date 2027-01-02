// A Markdown code fence: where a text's fences open and close, a fence that no text inside it can close, and the sign
// that tells the fences gg writes in a comment from an Agent's.

// A fence's character and the length of the run that opened it.
export interface FenceOpening {
  char: string;
  ticks: number;
}
// Where a fence line's run starts and ends; an opening line carries its fence.
export interface FenceMark {
  index: number;
  end: number;
  fence?: FenceOpening;
  tag?: undefined;
}

// A Markdown fence, found by line as Markdown finds it: a run of three or more backticks or tildes opens it (a backtick
// fence's info string holds no backtick), and the first later line holding only a run of as many of that character
// closes it. A template renders what the fence holds and fences it again past the runs in it (fenceOf).
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/gm;
export function fences(text: string): FenceMark[] {
  const marks: FenceMark[] = [];
  let open: FenceOpening | null = null;
  for (const match of text.matchAll(FENCE)) {
    const [line, run, rest] = match;
    const index = match.index + line.indexOf(run);
    if (!open && !(run[0] === '`' && rest.includes('`'))) {
      open = { char: run[0], ticks: run.length };
      marks.push({ index, end: index + run.length, fence: open });
    } else if (open && run[0] === open.char && run.length >= open.ticks && /^[ \t]*\r?$/.test(rest)) {
      marks.push({ index, end: index + run.length + rest.match(/^[ \t]*/)![0].length });
      open = null;
    }
  }
  return marks;
}

// `held` is what the fence holds, its info string first. The fence outruns any run of its character in it so agent text
// cannot close it early; an info string that came to hold a backtick takes a tilde fence, which Markdown allows it.
export function fenceOf(held: string, { char, ticks }: FenceOpening): string {
  const used = char === '`' && held.split('\n', 1)[0].includes('`') ? '~' : char;
  const runs = held.match(used === '`' ? /`+/g : /~+/g) ?? [];
  const fence = used.repeat(runs.reduce((most, run) => Math.max(most, run.length + 1), ticks));
  return `${fence}${held}${fence}`;
}

// The sign, an invisible character, ends the first line of each fence gg writes in a comment. A finished comment cannot
// say who wrote a fence, so what gg fences or renders into one loses the sign first (`unsigned`), and
// lib/comment-text.ts cuts the signed ones alone (`SIGNED`: indent, run, info string, what it holds). Only the saved
// comment carries the sign (#774 D6 A).
const SIGN = '\u2063';
export const SIGNED = /^( {0,3})(`{3,}(?!`)|~{3,}(?!~))([^\n]*)\u2063\r?\n([^]*?)(?:(?<!`)(?=`)|(?<!~)(?=~))\2/gm;
export const signedFenceOf = (held: string, opening: FenceOpening): string =>
  fenceOf(held.replace(/(?=\r?\n)/, SIGN), opening);
export const unsigned = (text: string): string => text.replaceAll(SIGN, '');
