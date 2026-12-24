import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as commentText from '../../lib/comment-text.ts';
import * as render from '../../lib/render.ts';
import * as actionMarkerParts from '../support/action-marker-parts.ts';
import * as tempDirectory from '../support/temp-directory.ts';
import * as marker from '../../lib/marker.ts';

const MARKER_LINE = marker.markerComment(marker.formatMarker(actionMarkerParts.parts));
const KEPT = () => 'the file keeps it all';

// A comment that says why the Ticket stopped is worth more than the file that keeps the rest of it.
test('a text gg cannot keep in a file is still cut, and its comment says it was not kept (#774)', (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-comment-text-');
  // A file where the directory of Runs would be.
  writeFileSync(join(commonDir, 'gg'), '');
  const keep = commentText.keepIn({ record: { commonDir }, run: 'run-1' });
  const posted = commentText.posted(`It stopped.\n${'x'.repeat(300_000)}\nRun gg run 15.\n`, keep);
  assert.ok(posted.startsWith('It stopped.\n'), posted.slice(0, 100));
  assert.ok(posted.endsWith('\nRun gg run 15.\n'), posted.slice(-100));
  assert.match(posted, /gg could not keep the rest in a file \(E[A-Z]+\)/);
});

// A resume finds a posted comment by its Action Marker; one it cannot find is posted twice.
test('a cut comment keeps an Action Marker its template put in the middle, inside a block (#774)', () => {
  const lines = 'a line of the text\n'.repeat(10_000);
  const body = `<details>\n\n${lines}\n${MARKER_LINE}\n\n${lines}\n</details>\n`;
  const posted = commentText.posted(body, KEPT);
  assert.ok(Buffer.byteLength(posted) <= 262_144, `posted at ${Buffer.byteLength(posted)} bytes`);
  assert.deepEqual(marker.parseMarker(posted), marker.parseMarker(body));
});

test('a cut comment that ends inside a fence longer than its end closes it once (#774)', () => {
  const posted = commentText.posted(`Before.\n\n~~~~\n${'text\n'.repeat(60_000)}~~~~\n\n${MARKER_LINE}\n`, KEPT);
  assert.equal(posted.match(/^~~~~$/gm)?.length, 2);
  assert.ok(posted.endsWith(`the file keeps it all.\n\n\n${MARKER_LINE}\n`), posted.slice(-200));
});

test('a comment names the file of a text it cut after its fence, and none for a whole text (#774)', async () => {
  const template = '```\n{{long}}\n```\n\n```\n{{short}}\n```\n\n{{marker}}\n';
  const context = { long: `first\n${'x'.repeat(2990)}\nlast`, short: 'short' };
  const actionMarker = marker.formatMarker(actionMarkerParts.parts);
  const asked = { redact: String, keep: KEPT };
  assert.equal(
    await render.publicComment(template, context, actionMarker, asked),
    `\`\`\`\n${'x'.repeat(2990)}\nlast\n\`\`\`\n\nCut to its last lines: the file keeps it all.\n\n` +
      `\`\`\`\nshort\n\`\`\`\n\n${MARKER_LINE}\n`,
  );
});
