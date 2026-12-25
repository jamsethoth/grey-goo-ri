// The one rule for a comment gg writes, on a Ticket or a PR (#774 D4 A). It is saved whole and cut once, as it is
// posted: each long text a fence holds, and the whole comment past what GitHub takes, lose their middle, and one file
// in the Run directory, which the comment names, keeps the comment whole.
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
// The end of a cut comment, which holds its next step: room for three excerpts at 3 bytes a character.
const TAIL_LIMIT = 32_768;
// Each end of a cut text: the two and the count of what is between them stay within publicText.DETAIL_LIMIT.
const EXCERPT_END = 1460;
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
// The line gg puts in its place.
type GapLine = (left: LeftOut) => string;

// A long fenced text cut in a comment: where its gap line is, and what the comment lost there, less that line.
interface Cut extends LeftOut {
  index: number;
}

// A comment with each long fenced text cut in its middle, in a fence of its own, since the text's runs of backticks may
// be what was left out.
function shortened(body: string, gapLine: GapLine): { short: string; cuts: Cut[] } {
  const marks = fence.fences(body);
  const cuts: Cut[] = [];
  let short = '';
  let from = 0;
  for (const [place, { index, end, fence: opening }] of marks.entries()) {
    if (!opening) continue;
    const close = marks[place + 1] ?? { index: body.length, end: body.length };
    const [info, ...lines] = body.slice(end, close.index).split('\n');
    const text = lines.join('\n').replace(/\n$/, '');
    if (text.length <= publicText.DETAIL_LIMIT) continue;
    const first = text.slice(0, startOf(text, EXCERPT_END));
    const last = text.slice(endOf(text, text.length - EXCERPT_END));
    const left = leftOut(text.slice(first.length, text.length - last.length));
    const words = gapLine(left);
    short += body.slice(from, index);
    const held = `${info}\n${first}\n${words}\n${last}\n`;
    cuts.push({
      index: short.length + held.indexOf(words, info!.length + first.length),
      lines: left.lines - 1,
      characters: left.characters - words.length,
    });
    short += fence.fenceOf(held, { ...opening, ticks: 3 });
    from = close.end;
  }
  return { short: short + body.slice(from), cuts };
}

const DETAILS = /<details\b|<\/details\s*>/gi;

// A part of a comment as it reads alone: the fence and the details blocks it leaves open are closed, and a closing
// details tag whose block opened before it is dropped. A tag inside a fence is text.
function alone(part: string): string {
  const marks = fence.fences(part);
  let next = 0;
  let open = 0;
  const text = part.replace(DETAILS, (tag, index: number) => {
    while (next < marks.length && marks[next]!.index < index) next++;
    if (marks[next - 1]?.fence) return tag;
    if (!tag.startsWith('</')) open++;
    else if (open) open--;
    else return '';
    return tag;
  });
  const fenced = marks.at(-1)?.fence;
  return text + (fenced ? `\n${fenced.char.repeat(fenced.ticks)}` : '') + '\n</details>'.repeat(open);
}

// The end of a comment from `start`, its fence opened again when it starts inside one. A fence longer than the end can
// hold has no closing line there, so a shorter one does as well and leaves the comment its room.
function endFrom(body: string, start: number): string {
  const open = fence.fences(body).findLast(({ index }) => index < start)?.fence;
  const opening = open ? `${open.char.repeat(Math.min(open.ticks, TAIL_LIMIT))}\n` : '';
  return alone(opening + body.slice(start));
}

// The characters in the first `limit` bytes of a text.
function charactersIn(text: string, limit: number): number {
  const bytes = Buffer.from(text);
  let end = Math.max(0, Math.min(limit, bytes.length));
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.toString('utf8', 0, end).length;
}

// A comment that ends with the Action Marker of `body`, which a resume finds it by, wherever the marker was cut from.
function marked(text: string, body: string): string {
  const [given, kept] = [body, text].map((from) => marker.parseMarker(from));
  if (!given || (kept && marker.formatMarker(kept) === marker.formatMarker(given))) return text;
  return `${text}\n${marker.markerComment(marker.formatMarker(given))}\n`;
}

// A comment past GitHub's limit even with its long texts cut: its start and its end, with the gap line between them.
function fitted(short: string, cuts: Cut[], { body, gapLine }: { body: string; gapLine: GapLine }): string {
  const last = endOf(short, charactersIn(short, Buffer.byteLength(short) - TAIL_LIMIT));
  const end = endFrom(short, last);
  let limit = COMMENT_LIMIT - TAIL_LIMIT;
  for (;;) {
    const first = startOf(short, charactersIn(short, limit));
    const left = [leftOut(short.slice(first, last)), ...cuts.filter(({ index }) => index >= first && index < last)];
    const words = gapLine({
      lines: left.reduce((sum, { lines }) => sum + lines, 0),
      characters: left.reduce((sum, { characters }) => sum + characters, 0),
    });
    const text = marked(`${alone(short.slice(0, first))}\n\n${words}\n\n${end}`, body);
    const over = Buffer.byteLength(text) - COMMENT_LIMIT;
    if (over <= 0) return text;
    limit -= over;
  }
}

// A comment as gg posts it. A long text in a fence, and then the whole past GitHub's limit, keep their start and their
// end; the line between them says how much was left out and names the one file that keeps the comment whole.
export function posted(body: string, keep: Keep): string {
  let kept: string | undefined;
  const gapLine: GapLine = ({ lines, characters }) => {
    const counted = lines > 0 ? `${lines} line${lines === 1 ? '' : 's'}, ` : '';
    return `[... ${counted}${characters} characters left out: ${(kept ??= keep(body))} ...]`;
  };
  const { short, cuts } = shortened(body, gapLine);
  const whole = marked(short, body);
  return Buffer.byteLength(whole) <= COMMENT_LIMIT ? whole : fitted(short, cuts, { body, gapLine });
}
