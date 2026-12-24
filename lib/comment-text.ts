// The one rule for a comment gg writes, on a Ticket or a PR (#774): each long text in it is cut to an excerpt, the
// whole comment to what GitHub takes, and a file in the Run directory, which the comment names, keeps what was cut.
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

// Keeps a text whole and gives the words that say where, for the comment that cut it.
export type Keep = (text: string) => string;

// Where a Run keeps the texts its comments cut.
export interface KeepContext {
  record: { commonDir: string };
  run: string;
}

// The file is named for its text, so two texts of a Run never share one and a comment posted again names the same file.
// Its path starts at the .git directory, since a comment shows an absolute path as `[local]`. A file that cannot be
// written must not lose the comment, which says why the Ticket stopped.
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

// How an excerpt keeps a text's first whole lines, where any other keeps its last. `labelled`: the first line is the
// label its caller always gives (`Reply from <actor>:`), kept apart, so an over-long line under it keeps its head
// (#499). `whole`: another place that holds the lines left out, or null.
export interface Head {
  labelled: boolean;
  whole: string | null;
}

function headOf(text: string, { labelled, whole }: Head): string {
  const lines = text.split('\n');
  const label = labelled ? [lines.shift()!] : [];
  const room = publicText.DETAIL_LIMIT - (labelled ? label[0]!.length + 1 : 0);
  const { shown, more } = publicText.headLines(lines, room);
  return [...label, ...shown, ...(more ? [`and ${more} more${whole ? `; ${whole}` : ''}`] : [])].join('\n');
}

// A text as a comment shows it, whole while it is within the limit once redacted, and the note that goes after its
// fence once it is cut, naming the file that keeps it. A text cut with no `keep`, such as a PR body's, has no note.
export function excerpt(
  given: string,
  redact: publicText.Redact,
  { head, keep }: { head?: Head | null; keep?: Keep },
): { shown: string; note: string } {
  const text = redact(given);
  if (text.length <= publicText.DETAIL_LIMIT) return { shown: text, note: '' };
  const shown = head ? headOf(text, head) : publicText.publicTail(text, String);
  return { shown, note: keep ? `\n\nCut to its ${head ? 'first' : 'last'} lines: ${keep(given)}.` : '' };
}

const DETAILS = /^ {0,3}<details\b|<\/details\s*>/gim;

// Where a fence or a details block opens or closes, and the lines that would close what is open after it. A tag inside
// a fence is text.
function blockChanges(text: string): { index: number; closing: string }[] {
  let fenced = '';
  let details = 0;
  const marks = [
    ...fence.fences(text).map(({ index, fence: opening }) => ({ index, opening, tag: '' })),
    ...[...text.matchAll(DETAILS)].map(({ index, 0: tag }) => ({ index, opening: undefined, tag })),
  ].sort((first, second) => first.index - second.index);
  return marks.flatMap(({ index, opening, tag }) => {
    if (!tag) fenced = opening ? `\n${opening.char.repeat(opening.ticks)}` : '';
    else if (fenced) return [];
    else details = Math.max(0, details + (tag.startsWith('</') ? -1 : 1));
    return [{ index, closing: fenced + '\n</details>'.repeat(details) }];
  });
}

// The first `limit` bytes of a text, cut between characters.
function firstBytes(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  let end = Math.max(0, Math.min(limit, bytes.length));
  while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.toString('utf8', 0, end);
}

// The last whole lines of a comment that start outside every block, so they read as they did, and its Action Marker,
// which a resume finds the comment by, wherever its template put it.
function endOf(body: string): string {
  const from = firstBytes(body, Buffer.byteLength(body) - TAIL_LIMIT).length;
  const changes = blockChanges(body);
  const inside = changes.findLast(({ index }) => index < from)?.closing;
  const outside = inside ? changes.find(({ index, closing }) => index >= from && !closing)?.index : from;
  const newline = outside === undefined ? -1 : body.indexOf('\n', outside);
  const end = newline < 0 ? '' : body.slice(newline + 1);
  const parts = marker.parseMarker(body);
  if (!parts || marker.parseMarker(end)) return end;
  return `${end}\n${marker.markerComment(marker.formatMarker(parts))}\n`;
}

// The start of a comment in `limit` bytes: whole lines, or the head of a last line too long to leave out.
function startOf(body: string, limit: number): string {
  const start = firstBytes(body, limit);
  const newline = start.lastIndexOf('\n');
  return newline >= 0 && start.length - newline < 1000 ? start.slice(0, newline) : start;
}

// A comment as gg posts it, counted whole: past GitHub's limit it keeps its start and its end, with what is open where
// it is cut closed.
export function posted(body: string, keep: Keep): string {
  if (Buffer.byteLength(body) <= COMMENT_LIMIT) return body;
  const rest = `\n\nText was left out here to fit GitHub's limit for a comment: ${keep(body)}.\n\n${endOf(body)}`;
  let limit = COMMENT_LIMIT - Buffer.byteLength(rest);
  for (;;) {
    const start = startOf(body, limit);
    const cut = `${start}${blockChanges(start).at(-1)?.closing ?? ''}${rest}`;
    const over = Buffer.byteLength(cut) - COMMENT_LIMIT;
    if (over <= 0) return cut;
    limit -= over;
  }
}
