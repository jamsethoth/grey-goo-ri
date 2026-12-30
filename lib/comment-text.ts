// The one rule for a comment gg writes, on a Ticket or a PR (#774 D4 A). It is saved whole and cut once, as it is
// posted: each long text that gg or a template puts in a code fence of its own, and the whole comment past what GitHub
// takes, lose their middle, and one file in the Run directory, which the comment names, keeps the comment whole. gg
// signs its own fences as it writes them (lib/fence.ts); one an Agent writes counts only toward the whole comment.
// The Action Marker is put last here too, since gg knows its own comments by the line they end in (#809).
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as fence from './fence.ts';
import * as marker from './marker.ts';
import * as paths from './paths.ts';
import * as publicText from './public-text.ts';

// GitHub's own limit, met by a run on 2026-12-24: it took 262,144 bytes and refused one more with HTTP 422, though the
// refusal names 65,536 characters.
const COMMENT_LIMIT = 262_144;
// The ends of a comment cut to that limit, in characters: 240,000 bytes at most, since a character takes at most three
// bytes, its share of the two fence lines counted.
const COMMENT_ENDS = { start: 20_000, end: 60_000 };
// Each end of a cut text: the two and the count of what is between them stay within publicText.DETAIL_LIMIT.
const EXCERPT_ENDS = { start: 1460, end: 1460 };
// A line cut inside is left out whole when it shows fewer characters than this, and shown in part when it is longer.
const LONG_LINE = 1000;

// Keeps a comment whole and gives the words that say where, for the line that marks what was cut.
export type Keep = (text: string) => string;

// Where a Run keeps the comments it cut.
export interface KeepContext {
  record: { commonDir: string };
  run: string;
}

// The file is named for its text, so two comments of a Run never share one and a comment posted again in the same Run
// names the same file. Its path starts at the .git directory, since a comment shows an absolute path as `[local]`. A
// file that cannot be written must not lose the comment, which says why the Ticket stopped.
export const keepIn =
  ({ record: { commonDir }, run }: KeepContext): Keep =>
  (text) => {
    const directory = paths.runDirectory(commonDir, run);
    const file = `comment-${createHash('sha256').update(text).digest('hex').slice(0, 12)}.txt`;
    try {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, file), text);
    } catch (err) {
      return `gg could not keep the rest in a file (${(err as NodeJS.ErrnoException).code})`;
    }
    return `\`${basename(commonDir)}/gg/runs/${run}/${file}\` on the machine gg ran on keeps it all`;
  };

// Where a cut comment's shown start stops and its shown end starts: at a whole line, unless the line cut is too long to
// leave out, and never inside a character.
function startOf(text: string, offset: number): number {
  const from = publicText.firstCharacters(text, offset).length;
  const newline = text.lastIndexOf('\n', from);
  return newline >= 0 && from - newline < LONG_LINE ? newline : from;
}
function endOf(text: string, offset: number): number {
  const from = publicText.firstCharacters(text, offset).length;
  const newline = text.indexOf('\n', from - 1);
  return newline >= 0 && newline - from < LONG_LINE ? newline + 1 : from;
}

// What is left out between the two. A line that shows a part counts in the characters alone.
interface LeftOut {
  lines: number;
  characters: number;
}
const leftOut = (text: string): LeftOut => ({
  lines: Math.max(0, text.split('\n').length - 2),
  characters: text.length,
});
// The line gg puts in its place, with its line ending.
type GapLine = (left: LeftOut) => string;

// A cut made in a comment: where its gap line is, and what the comment lost there, less that line.
interface Cut extends LeftOut {
  index: number;
}

// A text without its middle, as a fence holds it: its two ends and the gap line, which counts what the `earlier` cuts
// in that middle lost too.
function middleOut(text: string, ends: typeof COMMENT_ENDS, gapLine: GapLine, earlier: Cut[] = []) {
  const first = startOf(text, ends.start);
  const last = endOf(text, text.length - ends.end);
  const lost = [leftOut(text.slice(first, last)), ...earlier.filter(({ index }) => index >= first && index < last)];
  const left = lost.reduce((sum, { lines, characters }) => ({
    lines: sum.lines + lines,
    characters: sum.characters + characters,
  }));
  const words = gapLine(left);
  const held = `\n${text.slice(0, first)}\n${words}${text.slice(last)}\n`;
  return { held, cut: { index: first + 2, lines: left.lines - 1, characters: left.characters - words.length } };
}

// A comment without gg's signs, each long text gg fenced cut in its middle, in a fence of its own, since the text's
// runs of backticks may be what was left out. Each line gg adds keeps the fence's indent, which may hold it in a list
// item.
function shortened(body: string, gapLine: GapLine): { short: string; cuts: Cut[] } {
  const cuts: Cut[] = [];
  let short = '';
  let from = 0;
  for (const match of body.matchAll(fence.SIGNED)) {
    const [whole, indent, run, info, given] = match;
    const text = given.replace(/\n {0,3}$/, '');
    if (text.length <= publicText.DETAIL_LIMIT) continue;
    const { held, cut } = middleOut(text, EXCERPT_ENDS, (left) => indent + gapLine(left) + indent);
    const fenced = indent + fence.fenceOf(info + held + indent, { char: run[0], ticks: 3 });
    short += fence.unsigned(body.slice(from, match.index));
    cuts.push({ ...cut, index: short.length + fenced.indexOf(held) + cut.index });
    short += fenced;
    from = match.index + whole.length;
  }
  return { short: short + fence.unsigned(body.slice(from)), cuts };
}

// The line that carries a comment's Action Marker, or '' when it has none.
function markerLine(body: string): string {
  const parts = marker.parseMarker(body);
  return parts ? marker.markerComment(marker.formatMarker(parts)) : '';
}

// A comment that ends in the Action Marker of `body`, which a resume finds it by and gg knows its own comments by,
// wherever the marker stood or was cut from.
function marked(text: string, body: string): string {
  const given = markerLine(body);
  return !given || (marker.endsMarked(text) && markerLine(text) === given) ? text : `${text}\n${given}\n`;
}

// A comment as gg posts it. A long text in a fence, and then the whole past GitHub's limit, keep their start and their
// end; the line between them says how much was left out and names the one file that keeps the comment whole. The whole
// is then shown in a fence, as its source, so no Markdown the cut leaves open can hide its end.
export function posted(body: string, keep: Keep): string {
  let kept: string | undefined;
  const gapLine: GapLine = ({ lines, characters }) => {
    const counted = lines > 0 ? `${lines} line${lines === 1 ? '' : 's'}, ` : '';
    return `[... ${counted}${characters} characters left out: ${(kept ??= keep(fence.unsigned(body)))} ...]\n`;
  };
  const { short, cuts } = shortened(body, gapLine);
  const whole = marked(short, body);
  if (Buffer.byteLength(whole) <= COMMENT_LIMIT) return whole;
  const { held } = middleOut(short, COMMENT_ENDS, gapLine, cuts);
  // The Action Marker goes after the fence, which would show it.
  const source = `${held.replaceAll(markerLine(body), '').trimEnd()}\n`;
  return marked(fence.fenceOf(source, { char: '`', ticks: 3 }), body);
}
